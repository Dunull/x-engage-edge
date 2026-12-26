// X-Engaga-Astrove — background service worker
// 设置/每日状态留在扩展进程；第三方 AI 请求从此处发出，页面脚本不会接触 API Key。
// Firefox MV3 以 event page 运行（background.scripts），Chrome/Edge 以 service worker 运行。

const ext = typeof browser !== 'undefined' ? browser : chrome;

const DEFAULT_SETTINGS = {
  trendingThreshold: 1000,
  viralThreshold: 10000,
  stalledThreshold: 50,
  highReplyRate: 1,
  highRetweetRate: 0.5,
  highLikeRate: 3,
  badgeStyle: 'pill-solid',
  aiProvider: 'x-grok',
  aiModel: 'grok-3-latest',
  aiBaseUrl: 'https://api.openai.com/v1',
  aiOllamaUrl: 'http://127.0.0.1:11434/api/generate',
  aiOllamaModel: 'qwen2.5:3b',
  aiSysPrompt: '你是社交平台上的普通网友，用简体中文随口回一句评论。只输出这一句评论本身，最多{max}个字，口语化、像跟朋友聊天，不要引号、不要表情、不要话题标签、不要句末句号。',
  aiPromptTemplates: [
    { id: 'default', name: '默认评论', prompt: '[推文内容]\n\n为我生成针对该推文的{count}条评论，每条评论用代码块包裹' },
    { id: 'short', name: '短评（15字内）', prompt: '[推文内容]\n\n生成{count}条15字以内的口语短评，每条用代码块包裹' },
    { id: 'friendly', name: '友好互动', prompt: '[推文内容]\n\n生成{count}条友好、真诚的互动评论，每条用代码块包裹' },
    { id: 'question', name: '提问引导', prompt: '[推文内容]\n\n生成{count}条能引导讨论的提问式评论，每条用代码块包裹' },
  ],
  aiSelectedPromptId: 'default',
  aiTemporaryChat: true,
  aiFollowPostLanguage: true,
  aiReplyLanguages: ['en', 'zh', 'ja', 'other'],
  aiReplyCount: 5,
  maxChars: 15,
  uiFontScale: 1.2,
  autoLike: false,
  autoReplyDraft: false,
  dailyLikeLimit: 100,
  dailyReplyLimit: 50,
  fullReplyPerRunLimit: 10,
  heatWindowMinutes: 15,
  chineseOnly: true,
  afterReplyLikeWaitMinMs: 2000,
  afterReplyLikeWaitMaxMs: 5000,
  enterPostWaitMinMs: 8000,
  enterPostWaitMaxMs: 13000,
  humanizeAutomation: true,
  humanActionEveryMin: 3,
  humanActionEveryMax: 6,
  humanPauseMinMs: 8000,
  humanPauseMaxMs: 18000,
  humanIdleMinMs: 300000,
  humanIdleMaxMs: 600000,
  followIntervalMs: 250,
  followCooldownMinMs: 120000,
  followCooldownMaxMs: 120000,
  followMaxFollowers: 5000,
  followMaxFollowing: 1000000,
  followMinRatioPercent: 80,
  unfollowMaxPerRun: 50,
  ownHandles: '',
  blockedUserIds: '',
  autoFollow: false,
  leaderboardEnabled: true,
  leaderboardCount: 10,
  themeMode: 'system',
  useTemplateOnFailure: false,
};

const LEGACY_DEFAULT_AI_SYSTEM_PROMPT = '你是 X 上的普通用户。按照用户指令生成自然、具体、可直接发布的候选回复；只输出候选回复正文，不要解释。';
const PAGE_AUTOMATION_STORAGE_KEY = 'xeePageAutomationByTab';
const PAGE_AUTOMATION_DEFAULTS = {
  autoReplyFull: false,
  autoFollowFull: false,
  unfollowNonBlueV: false,
  followBlueFollowers: false,
};
const PAGE_AUTOMATION_FEATURES = new Set(Object.keys(PAGE_AUTOMATION_DEFAULTS));
let pageAutomationQueue = Promise.resolve();

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function createDailyRecord() {
  return { date: todayKey(), replyCount: 0, draftCount: 0, likeCount: 0, followCount: 0, followedAccounts: [], done: {} };
}

let dailyMutationQueue = Promise.resolve();

function queueDailyMutation(operation) {
  const pending = dailyMutationQueue.then(operation);
  dailyMutationQueue = pending.catch(() => undefined);
  return pending;
}

// 旧版本用 trending / viral / lowVelocityThreshold（更早还有 wiltedThreshold）保存阈值，
// 新版本改为与热度等级同名的 trendingThreshold / viralThreshold / stalledThreshold；
// 读取时把旧键迁移到新键，页面与设置面板只使用新键。
const LEGACY_THRESHOLD_KEYS = ['trending', 'viral', 'lowVelocityThreshold', 'wiltedThreshold'];

async function getSettings() {
  const syncKeys = [...Object.keys(DEFAULT_SETTINGS), ...LEGACY_THRESHOLD_KEYS];
  const sync = await ext.storage.sync.get(syncKeys);
  const local = await ext.storage.local.get(['aiApiKey']);
  const merged = { ...DEFAULT_SETTINGS, ...sync };
  if (merged.aiSysPrompt === LEGACY_DEFAULT_AI_SYSTEM_PROMPT) {
    merged.aiSysPrompt = DEFAULT_SETTINGS.aiSysPrompt;
    await ext.storage.sync.set({ aiSysPrompt: DEFAULT_SETTINGS.aiSysPrompt });
  }
  const migrate = (nextKey, legacyKeys) => {
    if (sync[nextKey] !== undefined) return;
    for (const legacyKey of legacyKeys) {
      const value = Number(sync[legacyKey]);
      if (sync[legacyKey] !== undefined && Number.isFinite(value) && value >= 0) {
        merged[nextKey] = legacyKey === 'lowVelocityThreshold' && value === 20
          ? DEFAULT_SETTINGS[nextKey] : value;
        return;
      }
    }
  };
  migrate('stalledThreshold', ['lowVelocityThreshold', 'wiltedThreshold']);
  migrate('trendingThreshold', ['trending']);
  migrate('viralThreshold', ['viral']);
  merged.aiApiKey = local.aiApiKey || '';
  return merged;
}

async function saveSettings(patch) {
  const { aiApiKey, ...rest } = patch || {};
  await ext.storage.sync.set(rest);
  if (aiApiKey !== undefined) await ext.storage.local.set({ aiApiKey: String(aiApiKey || '') });
  return getSettings();
}

function isSupportedXPageUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && ['x.com', 'www.x.com', 'pro.x.com'].includes(url.hostname);
  } catch (_) { return false; }
}

function requirePageAutomationTab(sender) {
  if (!sender?.tab || !Number.isInteger(sender.tab.id) || sender.frameId !== 0
    || !isSupportedXPageUrl(sender.tab.url || sender.url)) {
    throw new Error('本页自动化按钮只允许从 X 主页面操作');
  }
  return sender.tab.id;
}

function queuePageAutomationTask(task) {
  const operation = pageAutomationQueue.then(task);
  pageAutomationQueue = operation.catch(() => undefined);
  return operation;
}

async function handlePageAutomationRequest(message, sender) {
  const tabId = requirePageAutomationTab(sender);
  const action = String(message?.action || 'get');
  const feature = String(message?.feature || '');
  if (!['get', 'toggle', 'stop'].includes(action)) throw new Error('无效的本页自动化操作');
  if (action !== 'get' && !PAGE_AUTOMATION_FEATURES.has(feature)) throw new Error('无效的本页自动化功能');

  return queuePageAutomationTask(async () => {
    const stored = await ext.storage.session.get([PAGE_AUTOMATION_STORAGE_KEY]);
    const allStates = stored[PAGE_AUTOMATION_STORAGE_KEY] || {};
    const tabKey = String(tabId);
    const status = { ...PAGE_AUTOMATION_DEFAULTS, ...(allStates[tabKey] || {}) };
    if (action === 'stop') {
      status[feature] = false;
      if (!Object.values(status).some(Boolean)) delete allStates[tabKey];
      else allStates[tabKey] = status;
      await ext.storage.session.set({ [PAGE_AUTOMATION_STORAGE_KEY]: allStates });
      return { ok: true, status };
    }
    if (action === 'toggle') {
      const nextValue = !status[feature];
      status[feature] = nextValue;
      // 「一键取关」与「一键回关」共用同一套页面队列，同一时间只允许启用其中一个。
      const relationPair = { unfollowNonBlueV: 'followBlueFollowers', followBlueFollowers: 'unfollowNonBlueV' };
      if (nextValue && relationPair[feature]) status[relationPair[feature]] = false;
      if (!Object.values(status).some(Boolean)) delete allStates[tabKey];
      else allStates[tabKey] = status;
      await ext.storage.session.set({ [PAGE_AUTOMATION_STORAGE_KEY]: allStates });
    }
    return { ok: true, status };
  });
}

async function clearPageAutomationForTab(tabId) {
  return queuePageAutomationTask(async () => {
    const stored = await ext.storage.session.get([PAGE_AUTOMATION_STORAGE_KEY]);
    const allStates = stored[PAGE_AUTOMATION_STORAGE_KEY] || {};
    if (!Object.prototype.hasOwnProperty.call(allStates, String(tabId))) return;
    delete allStates[String(tabId)];
    await ext.storage.session.set({ [PAGE_AUTOMATION_STORAGE_KEY]: allStates });
  });
}

function normalizeLastAiRequest(value) {
  const raw = String(value || '');
  if (!raw) return '';
  try { return JSON.stringify(JSON.parse(raw), null, 2); }
  catch (_) { return JSON.stringify({ legacyRequest: raw }, null, 2); }
}

function formatLastAiRequest(value) {
  const normalized = normalizeLastAiRequest(value);
  return normalized ? `(${normalized})` : '';
}

async function getStatus() {
  const local = await ext.storage.local.get(['daily', 'lastAiReq', 'lastAiResp', 'lastAiName', 'logs', 'followCooldownUntil']);
  const normalizedAiRequest = normalizeLastAiRequest(local.lastAiReq);
  if (normalizedAiRequest && normalizedAiRequest !== local.lastAiReq) {
    await ext.storage.local.set({ lastAiReq: normalizedAiRequest });
  }
  const lastAiReq = formatLastAiRequest(normalizedAiRequest);
  let daily = local.daily || {};
  if (daily.date !== todayKey()) {
    daily = await queueDailyMutation(async () => {
      const { daily: latest } = await ext.storage.local.get(['daily']);
      if (latest?.date === todayKey()) return latest;
      const reset = createDailyRecord();
      await ext.storage.local.set({ daily: reset });
      return reset;
    });
  }
  return {
    date: daily.date,
    replyCount: daily.replyCount || 0,
    draftCount: daily.draftCount || 0,
    likeCount: daily.likeCount || 0,
    followCount: daily.followCount || 0,
    followCooldownUntil: Math.max(0, Number(local.followCooldownUntil) || 0),
    doneCount: Object.keys(daily.done || {}).length,
    lastAiReq,
    lastAiResp: local.lastAiResp || '',
    lastAiName: local.lastAiName || '',
    logs: local.logs || [],
  };
}

function configuredFollowCooldownMs(settings = null, explicitWaitMs = 0) {
  const source = settings || {};
  const parse = (value) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.min(3600000, Math.max(1000, Math.round(n))) : 0;
  };
  const configuredMin = parse(source.followCooldownMinMs);
  const configuredMax = parse(source.followCooldownMaxMs);
  if (configuredMin || configuredMax) {
    const low = Math.min(configuredMin || configuredMax, configuredMax || configuredMin);
    const high = Math.max(configuredMin || configuredMax, configuredMax || configuredMin);
    return low === high ? low : Math.round(low + Math.random() * (high - low));
  }
  const explicit = parse(explicitWaitMs);
  if (explicit) return explicit;
  return 120000;
}

async function startFollowCooldown(reason = '', explicitWaitMs = 0) {
  const now = Date.now();
  const { followCooldownUntil: existing = 0 } = await ext.storage.local.get(['followCooldownUntil']);
  const settings = await getSettings().catch(() => ({}));
  const waitMs = configuredFollowCooldownMs(settings, explicitWaitMs);
  const until = Math.max(Number(existing) || 0, now + waitMs);
  await ext.storage.local.set({ followCooldownUntil: until });
  await appendLog(`检测到关注限流，暂停自动关注约 ${Math.max(1, Math.round(waitMs / 1000))} 秒${reason ? `（${String(reason).slice(0, 120)}）` : ''}`);
  return until;
}

async function appendLog(line) {
  const { logs } = await ext.storage.local.get(['logs']);
  const arr = Array.isArray(logs) ? logs : [];
  arr.push(`${new Date().toLocaleTimeString()}  ${line}`);
  while (arr.length > 200) arr.shift();
  await ext.storage.local.set({ logs: arr });
}

function sanitizeAiEndpoint(endpoint) {
  try {
    const url = new URL(String(endpoint || ''));
    url.username = '';
    url.password = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (/key|token|secret|auth/i.test(key)) url.searchParams.delete(key);
    }
    return url.href;
  } catch (_) { return String(endpoint || '').slice(0, 500); }
}

async function recordLastAiRequest(request) {
  let text;
  try { text = JSON.stringify(request, null, 2); }
  catch (_) { text = JSON.stringify({ request: '[unserializable]' }, null, 2); }
  if (text.length > 100000) {
    text = JSON.stringify({ truncated: true, preview: text.slice(0, 99000) }, null, 2);
  }
  await ext.storage.local.set({ lastAiReq: text });
}

function validTweetId(tweetId) {
  return /^\d{1,30}$/.test(String(tweetId || ''));
}

async function bumpDaily(kind, tweetId, targetId = '') {
  if (kind === 'follow') {
    if (!/^[A-Za-z0-9_]{1,15}$/.test(String(targetId || ''))) throw new Error('无效的关注用户');
  } else {
    if (!['reply', 'draft', 'like'].includes(kind)) throw new Error('无效的每日计数类型');
    if (!validTweetId(tweetId)) throw new Error('无效的帖子 ID');
  }
  return queueDailyMutation(async () => {
    const { daily } = await ext.storage.local.get(['daily']);
    const d = daily && daily.date === todayKey() ? daily : createDailyRecord();
    if (kind === 'reply') d.replyCount = (d.replyCount || 0) + 1;
    if (kind === 'draft') d.draftCount = (d.draftCount || 0) + 1;
    if (kind === 'like') d.likeCount = (d.likeCount || 0) + 1;
    if (kind === 'follow' && targetId) {
      const account = String(targetId).toLowerCase();
      const followedAccounts = Array.isArray(d.followedAccounts) ? d.followedAccounts : [];
      if (!followedAccounts.includes(account)) {
        followedAccounts.push(account);
        d.followCount = (Number(d.followCount) || 0) + 1;
      }
      d.followedAccounts = followedAccounts;
    }
    if (kind !== 'follow' && tweetId) {
      d.done = d.done || {};
      const previous = d.done[tweetId];
      d.done[tweetId] = previous && typeof previous === 'object' ? previous : (previous ? { done: true } : {});
      d.done[tweetId][kind || 'done'] = true;
    }
    await ext.storage.local.set({ daily: d });
    return d;
  });
}

async function markDone(tweetId, kind = 'done') {
  if (!validTweetId(tweetId) || !['done', 'like', 'draft', 'reply', 'follow'].includes(kind)) return;
  return queueDailyMutation(async () => {
    const { daily } = await ext.storage.local.get(['daily']);
    const d = daily && daily.date === todayKey() ? daily : createDailyRecord();
    d.done = d.done || {};
    const previous = d.done[tweetId];
    d.done[tweetId] = previous && typeof previous === 'object' ? previous : (previous ? { done: true } : {});
    d.done[tweetId][kind || 'done'] = true;
    await ext.storage.local.set({ daily: d });
  });
}

async function isDone(tweetId, kind = 'done') {
  if (!validTweetId(tweetId) || !['done', 'like', 'draft', 'reply', 'follow'].includes(kind)) return false;
  const { daily } = await ext.storage.local.get(['daily']);
  if (!daily || daily.date !== todayKey()) return false;
  const value = daily.done && daily.done[tweetId];
  if (value && typeof value === 'object') return !!value[kind || 'done'];
  return kind === 'done' && !!value;
}

async function enforceAiRateLimit(sender) {
  if (!sender?.tab || sender.frameId !== 0) throw new Error('AI 请求只允许来自 X 主页面');
  let origin = '';
  try { origin = new URL(sender.tab.url || sender.url || '').origin; } catch (_) {}
  if (!['https://x.com', 'https://www.x.com', 'https://pro.x.com'].includes(origin)) {
    throw new Error('AI 请求只允许来自 X 主页面');
  }
  const now = Date.now();
  const { aiRateLimits = {} } = await ext.storage.local.get(['aiRateLimits']);
  const key = String(sender.tab.id);
  const times = (Array.isArray(aiRateLimits[key]) ? aiRateLimits[key] : []).filter((time) => now - time < 60000);
  if (times.length >= 5) throw new Error('AI 请求过于频繁，请稍等一分钟后再试');
  times.push(now);
  const next = {};
  for (const [tabId, values] of Object.entries(aiRateLimits)) {
    const recent = Array.isArray(values) ? values.filter((time) => now - time < 60000) : [];
    if (recent.length) next[tabId] = recent;
  }
  next[key] = times;
  const keep = Object.entries(next).slice(-30);
  await ext.storage.local.set({ aiRateLimits: Object.fromEntries(keep) });
}

// ---------- AI providers (API keys stay in extension storage) -------------
function cleanKey(key) { return String(key || '').trim(); }

async function fetchText(url, options, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const text = await response.text();
    return { status: response.status, text };
  } finally { clearTimeout(timer); }
}

async function askGemini(settings, system, user) {
  const key = cleanKey(settings.aiApiKey);
  if (!key) throw new Error('Gemini 需要在设置中填写 API Key');
  let model = String(settings.aiModel || 'gemini-3.5-flash-lite').replace(/^models\//, '');
  if (!model || model === 'openai') model = 'gemini-3.5-flash-lite';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const requestBody = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: { temperature: 1.1, maxOutputTokens: 768 },
  };
  await recordLastAiRequest({
    provider: 'Gemini',
    method: 'POST',
    endpoint: sanitizeAiEndpoint(endpoint),
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': '[REDACTED]' },
    body: requestBody,
  });
  const response = await fetchText(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(requestBody),
  }, 30000);
  if (response.status >= 300) throw new Error(`Gemini HTTP ${response.status}: ${response.text.slice(0, 180)}`);
  const json = JSON.parse(response.text);
  const text = json?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '';
  if (!text && json?.error) throw new Error(`Gemini: ${json.error.message || '未知错误'}`);
  return text;
}

async function askOpenAICompat(settings, system, user) {
  const base = String(settings.aiBaseUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('AI Base URL 为空');
  const headers = { 'content-type': 'application/json' };
  const key = cleanKey(settings.aiApiKey);
  if (key) headers.authorization = `Bearer ${key}`;
  const endpoint = `${base}/chat/completions`;
  const requestBody = {
    model: settings.aiModel || 'gpt-4o-mini',
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 1.1,
  };
  await recordLastAiRequest({
    provider: 'OpenAI-compatible',
    method: 'POST',
    endpoint: sanitizeAiEndpoint(endpoint),
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      ...(key ? { authorization: 'Bearer [REDACTED]' } : {}),
    },
    body: requestBody,
  });
  const response = await fetchText(endpoint, {
    method: 'POST', headers,
    body: JSON.stringify(requestBody),
  }, 30000);
  if (response.status >= 300) throw new Error(`AI HTTP ${response.status}: ${response.text.slice(0, 180)}`);
  const json = JSON.parse(response.text);
  const text = json?.choices?.[0]?.message?.content || '';
  if (!text && json?.error) throw new Error(`AI: ${json.error.message || '未知错误'}`);
  return text;
}

async function askOllama(settings, system, user) {
  const url = settings.aiOllamaUrl || 'http://127.0.0.1:11434/api/generate';
  const requestBody = { model: settings.aiOllamaModel || 'qwen2.5:3b', prompt: `${system}\n${user}`, stream: false, options: { temperature: 1.0 } };
  await recordLastAiRequest({
    provider: 'Ollama',
    method: 'POST',
    endpoint: sanitizeAiEndpoint(url),
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: requestBody,
  });
  const response = await fetchText(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(requestBody),
  }, 45000);
  if (response.status >= 300) throw new Error(`Ollama HTTP ${response.status}: ${response.text.slice(0, 160)}`);
  return JSON.parse(response.text)?.response || '';
}
async function ollamaAlive(settings) {
  try {
    let base = settings.aiOllamaUrl || 'http://127.0.0.1:11434/api/generate';
    const apiAt = base.indexOf('/api/');
    if (apiAt > 0) base = base.slice(0, apiAt);
    const response = await fetchText(`${base}/api/tags`, { method: 'GET' }, 1500);
    return response.status >= 200 && response.status < 300;
  } catch (_) { return false; }
}

async function askPollinations(settings, system, user) {
  const model = settings.aiModel && !String(settings.aiModel).includes('gemini') ? settings.aiModel : 'openai';
  const seed = Math.floor(Math.random() * 999983);
  const requestBody = {
    model,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    temperature: 1.15,
    seed,
    private: true,
  };
  const endpoint = 'https://text.pollinations.ai/openai?referrer=x-engaga-astrove';
  await recordLastAiRequest({
    provider: 'Pollinations',
    method: 'POST',
    endpoint: sanitizeAiEndpoint(endpoint),
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: requestBody,
  });
  const response = await fetchText(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody),
  }, 30000);
  if (response.status === 402 || response.status === 429) throw new Error('Pollinations 限流，请稍后再试');
  if (response.status >= 300) throw new Error(`Pollinations HTTP ${response.status}: ${response.text.slice(0, 160)}`);
  const json = JSON.parse(response.text);
  return json?.choices?.[0]?.message?.content || '';
}
function templateReply() {
  const replies = ['哈哈哈有道理', '这个真不错', '太真实了', '学到了，谢谢分享', '我也这么觉得', '哈哈哈同感'];
  return replies[Math.floor(Math.random() * replies.length)];
}

async function runAiPrompt(settings, system, user) {
  const provider = settings.aiProvider;
  const call = async (name, fn) => {
    try {
      const text = await fn();
      if (text) {
        await ext.storage.local.set({ lastAiName: name, lastAiResp: text });
        return text;
      }
      await ext.storage.local.set({ lastAiName: `${name} ✕` });
      return '';
    } catch (error) {
      await ext.storage.local.set({ lastAiName: `${name} ✕` });
      await appendLog(`AI 失败 (${name}) ${error.message}`);
      throw error;
    }
  };
  if (provider === 'x-grok') throw new Error('Grok 生成需要在 X 页面内完成，请使用时间线上的 AI 按钮');
  if (provider === 'ollama') return call('Ollama', () => askOllama(settings, system, user));
  if (provider === 'gemini') return call('Gemini', () => askGemini(settings, system, user));
  if (provider === 'openai') return call('OpenAI 兼容接口', () => askOpenAICompat(settings, system, user));
  if (provider === 'pollinations') return call('Pollinations', () => askPollinations(settings, system, user));

  // 自动回退：Ollama → OpenAI 兼容接口 → Pollinations。
  if (await ollamaAlive(settings)) {
    const text = await call('Ollama', () => askOllama(settings, system, user)).catch(() => '');
    if (text) return text;
  }
  if (settings.aiBaseUrl && cleanKey(settings.aiApiKey)) {
    const text = await call('OpenAI 兼容接口', () => askOpenAICompat(settings, system, user)).catch(() => '');
    if (text) return text;
  }
  const text = await call('Pollinations', () => askPollinations(settings, system, user)).catch(() => '');
  if (text) return text;
  if (settings.useTemplateOnFailure) return templateReply();
  throw new Error('所有 AI 服务商均不可用，请检查设置');
}

// ---------- FxTwitter profile helpers (public API; no API key) ----------
// 参考用户提供的 scan_bluev.py：api.fxtwitter.com/2/profile/<handle> 返回粉丝/关注数
// 与认证信息，/2/profile/<handle>/followers 返回关注者列表。请求从扩展进程发出，
// 内容脚本无需直接跨域访问。该 API 有 1-2 秒 CDN 缓存，因此仅用于关注筛选。
const FX_API_BASE = 'https://api.fxtwitter.com';
const FX_API_TIMEOUT_MS = 15000;
const FX_API_USER_AGENT = 'XEngagaAstrove/1.1 (Chrome/Firefox Extension; +https://github.com/Dunull/x-engage-edge)';
const FX_HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

function normalizeFxProfile(user) {
  if (!user || typeof user !== 'object') return null;
  const screenName = String(user.screen_name || user.handle || '').replace(/^@/, '');
  if (!FX_HANDLE_RE.test(screenName)) return null;
  const verification = user.verification || {};
  const verified = Boolean(verification.verified || user.verified);
  const verifiedType = verification.type || null;
  // 注意：APIUser 的 `followers` 是当前用户自己的粉丝数，而关系列表里的
  // 每个条目同样带有该用户的 followers/following，因此可复用同一字段名。
  return {
    handle: screenName,
    name: String(user.name || ''),
    followers: Math.max(0, Number(user.followers) || 0),
    following: Math.max(0, Number(user.following) || 0),
    verified,
    verifiedType,
    protected: Boolean(user.protected),
    description: String(user.description || user.raw_description?.text || ''),
    joined: String(user.joined || ''),
  };
}

async function fxFetchProfile(handle) {
  const normalized = String(handle || '').replace(/^@/, '');
  if (!FX_HANDLE_RE.test(normalized)) throw new Error('无效的 X 用户名');
  const url = `${FX_API_BASE}/2/profile/${encodeURIComponent(normalized)}`;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FX_API_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': FX_API_USER_AGENT, accept: 'application/json' },
        signal: controller.signal,
      });
      const text = await response.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch (_) {}
      if (!response.ok || !payload) {
        lastError = new Error(`FxTwitter HTTP ${response.status}`);
        continue;
      }
      if (Number(payload.code) !== 200 || !payload.user) {
        // 404 / 403 / suspended 等业务错误：该账号无法获取资料，重试没有意义。
        return null;
      }
      return normalizeFxProfile(payload.user);
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError) console.warn('[XEE] FxTwitter profile failed:', lastError.message || lastError);
  return null;
}

async function fxFetchRelationList(handle, relation, count = 100, cursor = '') {
  const normalized = String(handle || '').replace(/^@/, '');
  if (!FX_HANDLE_RE.test(normalized)) throw new Error('无效的 X 用户名');
  if (!['followers', 'following'].includes(relation)) throw new Error('无效的关系列表类型');
  const pageCount = Math.max(1, Math.min(100, Number(count) || 100));
  const cursorParam = cursor ? `&cursor=${encodeURIComponent(String(cursor).slice(0, 400))}` : '';
  const url = `${FX_API_BASE}/2/profile/${encodeURIComponent(normalized)}/${relation}?count=${pageCount}${cursorParam}`;
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FX_API_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': FX_API_USER_AGENT, accept: 'application/json' },
        signal: controller.signal,
      });
      const text = await response.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch (_) {}
      if (!response.ok || !payload) {
        lastError = new Error(`FxTwitter HTTP ${response.status}`);
        continue;
      }
      if (Number(payload.code) !== 200) return { users: [], cursor: null };
      const rawUsers = Array.isArray(payload.results)
        ? payload.results
        : Array.isArray(payload.users) ? payload.users : [];
      const users = rawUsers.map(normalizeFxProfile).filter(Boolean);
      const nextCursor = payload.cursor?.bottom || payload.cursor || null;
      return { users, cursor: typeof nextCursor === 'string' ? nextCursor : null };
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastError) console.warn(`[XEE] FxTwitter ${relation} failed:`, lastError.message || lastError);
  return null;
}

async function fxFetchFollowers(handle, count = 100, cursor = '') {
  return fxFetchRelationList(handle, 'followers', count, cursor);
}

async function fxFetchFollowing(handle, count = 100, cursor = '') {
  return fxFetchRelationList(handle, 'following', count, cursor);
}

ext.runtime.onInstalled.addListener(async () => {
  const keys = [...Object.keys(DEFAULT_SETTINGS), ...LEGACY_THRESHOLD_KEYS, 'leaderboardAutoEnabled'];
  const existing = await ext.storage.sync.get(keys);
  const shouldEnableLeaderboard = existing.leaderboardAutoEnabled !== true;
  // Migrate values that were still set to the prior defaults; preserve other user choices.
  const pickThreshold = (nextKey, legacyKeys) => {
    if (existing[nextKey] !== undefined) return existing[nextKey];
    for (const legacyKey of legacyKeys) {
      const value = Number(existing[legacyKey]);
      if (existing[legacyKey] !== undefined && Number.isFinite(value) && value >= 0) {
        return legacyKey === 'lowVelocityThreshold' && value === 20 ? DEFAULT_SETTINGS[nextKey] : value;
      }
    }
    return DEFAULT_SETTINGS[nextKey];
  };
  const stalledThreshold = pickThreshold('stalledThreshold', ['lowVelocityThreshold', 'wiltedThreshold']);
  const trendingThreshold = pickThreshold('trendingThreshold', ['trending']);
  const viralThreshold = pickThreshold('viralThreshold', ['viral']);
  const storedFollowInterval = Number(existing.followIntervalMs);
  const followIntervalMs = existing.followIntervalMs !== undefined
    && Number.isFinite(storedFollowInterval) && storedFollowInterval > 0
    ? (storedFollowInterval === 60000 ? DEFAULT_SETTINGS.followIntervalMs : storedFollowInterval)
    : DEFAULT_SETTINGS.followIntervalMs;
  const aiModel = existing.aiModel === 'gemini-2.5-flash'
    ? 'gemini-3.5-flash-lite'
    : existing.aiModel || DEFAULT_SETTINGS.aiModel;
  const migrated = { ...DEFAULT_SETTINGS, ...existing, stalledThreshold, trendingThreshold, viralThreshold, followIntervalMs, aiModel };
  for (const legacyKey of LEGACY_THRESHOLD_KEYS) delete migrated[legacyKey];
  await ext.storage.sync.set({
    ...migrated,
    // Migrate older installs once so the current-page leaderboard starts enabled;
    // after this migration the user's own quick-toggle preference is respected.
    leaderboardEnabled: shouldEnableLeaderboard ? true : existing.leaderboardEnabled !== false,
    leaderboardAutoEnabled: true,
  });
  await ext.storage.sync.remove(LEGACY_THRESHOLD_KEYS);
});

ext.tabs.onRemoved.addListener((tabId) => {
  clearPageAutomationForTab(tabId).catch((error) => console.warn('[XEE] 清理本页自动化状态失败', error));
});

ext.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url && !isSupportedXPageUrl(changeInfo.url)) {
    clearPageAutomationForTab(tabId).catch((error) => console.warn('[XEE] 清理本页自动化状态失败', error));
  }
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.type === 'XEE_GET_PAGE_AUTOMATION' || message.type === 'XEE_TOGGLE_PAGE_AUTOMATION' || message.type === 'XEE_STOP_PAGE_AUTOMATION') {
        const action = message.type === 'XEE_TOGGLE_PAGE_AUTOMATION' ? 'toggle'
          : message.type === 'XEE_STOP_PAGE_AUTOMATION' ? 'stop' : 'get';
        sendResponse(await handlePageAutomationRequest({ ...message, action }, sender));
      } else if (message.type === 'XEE_GET_SETTINGS') {
        sendResponse({ ok: true, settings: await getSettings() });
      } else if (message.type === 'XEE_SAVE_SETTINGS') {
        sendResponse({ ok: true, settings: await saveSettings(message.patch) });
      } else if (message.type === 'XEE_GET_STATUS') {
        sendResponse({ ok: true, status: await getStatus() });
      } else if (message.type === 'XEE_FOLLOW_RATE_LIMIT') {
        const followCooldownUntil = await startFollowCooldown(String(message.reason || ''), Number(message.waitMs) || 0);
        sendResponse({ ok: true, followCooldownUntil });
      } else if (message.type === 'XEE_FX_PROFILE') {
        const profile = await fxFetchProfile(message.handle);
        sendResponse(profile ? { ok: true, profile } : { ok: false, error: '未能获取该账号资料' });
      } else if (message.type === 'XEE_FX_FOLLOWERS') {
        const result = await fxFetchFollowers(message.handle, message.count, message.cursor || '');
        sendResponse(result ? { ok: true, users: result.users, cursor: result.cursor } : { ok: false, error: '未能获取关注者列表' });
      } else if (message.type === 'XEE_FX_FOLLOWING') {
        const result = await fxFetchFollowing(message.handle, message.count, message.cursor || '');
        sendResponse(result ? { ok: true, users: result.users, cursor: result.cursor } : { ok: false, error: '未能获取关注中列表' });
      } else if (message.type === 'XEE_AI_GENERATE') {
        await enforceAiRateLimit(sender);
        const current = await getSettings();
        const { sys, usr } = message.payload || {};
        if (!sys || !usr || String(usr).length > 12000) throw new Error('AI 提示内容为空或过长');
        const systemPrompt = String(sys).slice(0, 4000);
        const userPrompt = String(usr);
        await recordLastAiRequest({
          provider: current.aiProvider,
          model: current.aiModel,
          systemPrompt,
          userPrompt,
        });
        const text = await runAiPrompt(current, systemPrompt, userPrompt);
        sendResponse({ ok: true, text });
      } else if (message.type === 'XEE_TEST_AI') {
        const current = await getSettings();
        const systemPrompt = '你是社交平台上的普通网友，只输出一条自然简短的测试回复';
        const userPrompt = '测试帖子：今天天气不错';
        await recordLastAiRequest({
          provider: current.aiProvider,
          model: current.aiModel,
          systemPrompt,
          userPrompt,
        });
        const text = await runAiPrompt(current, systemPrompt, userPrompt);
        sendResponse({ ok: true, text });
      } else if (message.type === 'XEE_AI_TRACE') {
        const text = String(message.text || '').slice(0, 20000);
        if (message.stage === 'request') {
          const request = message.request && typeof message.request === 'object'
            ? message.request
            : { provider: String(message.name || 'AI').slice(0, 50), prompt: text };
          await recordLastAiRequest(request);
        }
        if (message.stage === 'response') await ext.storage.local.set({ lastAiName: String(message.name || 'AI').slice(0, 50), lastAiResp: text });
        sendResponse({ ok: true });
      } else if (message.type === 'XEE_LOG') {
        await appendLog(String(message.line || '').slice(0, 500));
        sendResponse({ ok: true });
      } else if (message.type === 'XEE_BUMP_DAILY') {
        const daily = await bumpDaily(message.kind, message.tweetId, message.targetId);
        sendResponse({ ok: true, daily });
      } else if (message.type === 'XEE_MARK_DONE') {
        await markDone(message.tweetId, message.kind || 'done');
        sendResponse({ ok: true });
      } else if (message.type === 'XEE_IS_DONE') {
        sendResponse({ ok: true, done: await isDone(message.tweetId, message.kind || 'done') });
      } else if (message.type === 'XEE_RESET_DAILY') {
        await queueDailyMutation(() => ext.storage.local.set({ daily: createDailyRecord() }));
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: '未知请求类型' });
      }
    } catch (error) {
      sendResponse({ ok: false, error: error.message || String(error) });
    }
  })();
  return true;
});

ext.commands.onCommand.addListener(async (command) => {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) ext.tabs.sendMessage(tab.id, { type: 'XEE_COMMAND', command }).catch(() => {});
});
