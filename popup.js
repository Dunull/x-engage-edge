const ext = typeof browser !== 'undefined' ? browser : chrome;

const DEFAULTS = {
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
};

const AUTO_SAVE_DELAY_MS = 800;
let settings = { ...DEFAULTS };
let templateList = [];
let selectedTemplateId = 'default';
let pendingClearKey = false;
let settingsLoaded = false;
let saveQueue = Promise.resolve();
let activeSettingsSaves = 0;
let saveErrorMessage = '';
let followCooldownUntil = 0;
let pageAutomationStatus = {
  autoReplyFull: false,
  autoFollowFull: false,
  unfollowNonBlueV: false,
  followBlueFollowers: false,
};
let pageAutomationTabId = null;
let pageAutomationAvailable = false;
const autoSaveTimers = new Map();
const POPUP_FONT_SIZES = [8, 9, 10, 11, 12, 13, 16, 18, 21];
const darkScheme = window.matchMedia?.('(prefers-color-scheme: dark)') || null;

const $ = (id) => document.getElementById(id);

function normalizedFontScale(value = settings.uiFontScale) {
  const scale = Number(value);
  return [1, 1.1, 1.2, 1.3, 1.4].includes(scale) ? scale : 1.2;
}

function applyPopupFontScale(value = settings.uiFontScale) {
  const scale = normalizedFontScale(value);
  document.documentElement.style.setProperty('--xee-font-scale', String(scale));
  for (const size of POPUP_FONT_SIZES) {
    const variable = `--xee-font-size-${String(size).replace('.', '-')}px`;
    document.documentElement.style.setProperty(variable, `${Math.round(size * scale * 10) / 10}px`);
  }
}

function applyPopupTheme(mode = 'system') {
  const resolved = mode === 'dark' || (mode === 'system' && Boolean(darkScheme?.matches)) ? 'dark' : 'light';
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = mode;
  const label = { system: '跟随系统', light: '亮色模式', dark: '深色模式' }[mode] || '跟随系统';
  const status = $('overview-theme');
  if (status) status.textContent = label;
}

darkScheme?.addEventListener?.('change', () => {
  if ((settings.themeMode || 'system') === 'system') applyPopupTheme('system');
});

function renderFollowCooldown() {
  const remainingMs = Math.max(0, followCooldownUntil - Date.now());
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const formatted = `${String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:${String(remainingSeconds % 60).padStart(2, '0')}`;
  const overview = $('overview-follow-cooldown');
  if (overview) {
    overview.textContent = remainingMs ? formatted : '无';
    overview.dataset.state = remainingMs ? 'active' : 'inactive';
    overview.title = remainingMs ? 'X 关注限流后暂停自动关注中（冷却时长可在自动化设置中调整）' : '当前没有关注冷却';
  }
  const panel = $('follow-cooldown');
  if (panel) {
    panel.hidden = !remainingMs;
    panel.textContent = remainingMs ? `检测到关注限流，自动关注暂停：${formatted}` : '未触发关注冷却';
  }
}

const PAGE_AUTOMATION_LABELS = {
  autoFollowFull: '全自动关注',
  autoReplyFull: '全自动回复',
  unfollowNonBlueV: '一键取关非蓝 V',
  followBlueFollowers: '一键回关蓝 V 粉丝',
};

function updatePageAutomationUi() {
  const controls = [
    ['auto-follow-full', 'autoFollowFull', 'overview-auto-follow-full'],
    ['auto-reply-full', 'autoReplyFull', 'overview-auto-reply-full'],
    ['unfollow-non-blue', 'unfollowNonBlueV', 'overview-unfollow-non-blue'],
    ['follow-blue-followers', 'followBlueFollowers', 'overview-follow-blue-followers'],
  ];
  for (const [id, feature, statusId] of controls) {
    const enabled = Boolean(pageAutomationStatus[feature]);
    const button = $(id);
    if (button) {
      button.textContent = enabled ? '停止' : '启用';
      button.dataset.state = enabled ? 'enabled' : 'disabled';
      button.setAttribute('aria-pressed', String(enabled));
      button.disabled = !pageAutomationAvailable || button.dataset.busy === 'true';
      button.title = pageAutomationAvailable
        ? `${enabled ? '停止' : '启用'}当前标签页的${PAGE_AUTOMATION_LABELS[feature] || ''}`
        : '请在已加载 X-Engaga-Astrove 的 X 页面使用';
    }
    const status = $(statusId);
    if (status) {
      status.textContent = enabled ? '开启' : '关闭';
      status.dataset.state = enabled ? 'enabled' : 'disabled';
    }
  }
}

function updateOverviewStatus() {
  const flags = [
    ['overview-auto-like', settings.autoLike],
    ['overview-auto-draft', settings.autoReplyDraft],
    ['overview-auto-follow', settings.autoFollow],
    ['overview-leaderboard', settings.leaderboardEnabled],
  ];
  for (const [id, enabled] of flags) {
    const node = $(id);
    if (!node) continue;
    node.textContent = enabled ? '开启' : '关闭';
    node.dataset.state = enabled ? 'enabled' : 'disabled';
  }
  const providers = {
    'x-grok': 'X 内置 Grok', gemini: 'Google Gemini', openai: 'OpenAI 兼容接口',
    ollama: '本地 Ollama', pollinations: 'Pollinations', auto: '自动回退',
  };
  const provider = $('overview-ai-provider');
  if (provider) provider.textContent = providers[settings.aiProvider] || '未配置';
  applyPopupTheme(settings.themeMode || 'system');
  applyPopupFontScale(settings.uiFontScale);
  updatePageAutomationUi();
  renderFollowCooldown();
}

async function sendMessage(message) {
  return ext.runtime.sendMessage(message);
}

function activateTab(name) {
  document.querySelectorAll('.tab').forEach((button) => button.classList.toggle('is-active', button.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.toggle('is-active', panel.id === `tab-${name}`));
}

document.querySelectorAll('.tab').forEach((button) => button.addEventListener('click', () => activateTab(button.dataset.tab)));

function setHeaderStatus(state, label) {
  const node = $('page-status');
  node.dataset.state = state;
  node.querySelector('span').textContent = label;
}

async function activeTab() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function isXPage(tab) {
  try { return ['x.com', 'www.x.com', 'pro.x.com'].includes(new URL(tab?.url || '').hostname); }
  catch (_) { return false; }
}

let pageAutomationRefreshSeq = 0;
async function refreshPageAutomationStatus(tab = null) {
  const target = tab || await activeTab();
  const refreshId = ++pageAutomationRefreshSeq;
  pageAutomationStatus = {
    autoReplyFull: false,
    autoFollowFull: false,
    unfollowNonBlueV: false,
    followBlueFollowers: false,
  };
  pageAutomationAvailable = false;
  pageAutomationTabId = isXPage(target) ? target.id : null;
  updatePageAutomationUi();
  if (!pageAutomationTabId) return pageAutomationStatus;
  try {
    const response = await ext.tabs.sendMessage(target.id, { type: 'XEE_PAGE_AUTOMATION_GET' });
    if (refreshId !== pageAutomationRefreshSeq) return pageAutomationStatus;
    if (!response?.ok) throw new Error(response?.error || '无法读取本页自动化状态');
    pageAutomationStatus = {
      autoReplyFull: response.status?.autoReplyFull === true,
      autoFollowFull: response.status?.autoFollowFull === true,
      unfollowNonBlueV: response.status?.unfollowNonBlueV === true,
      followBlueFollowers: response.status?.followBlueFollowers === true,
    };
    pageAutomationAvailable = true;
  } catch (_) {
    if (refreshId !== pageAutomationRefreshSeq) return pageAutomationStatus;
    pageAutomationAvailable = false;
  }
  updatePageAutomationUi();
  return pageAutomationStatus;
}

async function loadSettings() {
  const response = await sendMessage({ type: 'XEE_GET_SETTINGS' });
  if (!response?.ok) throw new Error(response?.error || '读取设置失败');
  settings = { ...DEFAULTS, ...(response.settings || {}) };
  templateList = Array.isArray(settings.aiPromptTemplates) && settings.aiPromptTemplates.length
    ? settings.aiPromptTemplates.map((item, index) => ({ ...item, id: item.id || `template-${index + 1}` }))
    : DEFAULTS.aiPromptTemplates.map((item) => ({ ...item }));
  fillForm();
  return settings;
}

function setValue(id, value) {
  const element = $(id);
  if (!element) return;
  if (element.type === 'checkbox') element.checked = Boolean(value);
  else element.value = value ?? '';
}

function setDurationValue(id, value, divisor) {
  const milliseconds = Number(value);
  if (!Number.isFinite(milliseconds)) {
    setValue(id, '');
    return;
  }
  const duration = Math.max(10, milliseconds) / divisor;
  setValue(id, String(Number(duration.toPrecision(12))));
}

function fillForm() {
  setValue('ai-provider', settings.aiProvider);
  setValue('ai-model', settings.aiModel);
  setValue('ai-count', settings.aiReplyCount);
  setValue('ai-base-url', settings.aiBaseUrl);
  setValue('ollama-url', settings.aiOllamaUrl);
  setValue('ollama-model', settings.aiOllamaModel);
  // The password input masks the saved key as dots; the raw value stays in the extension popup only.
  setValue('ai-key', settings.aiApiKey || '');
  setValue('system-prompt', settings.aiSysPrompt);
  setValue('temporary-chat', settings.aiTemporaryChat);
  setValue('follow-post-language', settings.aiFollowPostLanguage);
  const savedReplyLanguages = Array.isArray(settings.aiReplyLanguages)
    ? settings.aiReplyLanguages.filter((language) => DEFAULTS.aiReplyLanguages.includes(language)) : [];
  const configuredReplyLanguages = savedReplyLanguages.length ? savedReplyLanguages : DEFAULTS.aiReplyLanguages;
  for (const language of DEFAULTS.aiReplyLanguages) {
    setValue(`reply-language-${language}`, configuredReplyLanguages.includes(language));
  }
  setValue('auto-like', settings.autoLike);
  setValue('auto-draft', settings.autoReplyDraft);
  setValue('chinese-only', settings.chineseOnly);
  setValue('daily-like-limit', settings.dailyLikeLimit);
  setValue('daily-reply-limit', settings.dailyReplyLimit);
  setValue('full-reply-per-run-limit', settings.fullReplyPerRunLimit);
  setValue('own-handles', settings.ownHandles);
  setValue('blocked-user-ids', settings.blockedUserIds);
  setDurationValue('enter-min', settings.enterPostWaitMinMs, 1000);
  setDurationValue('enter-max', settings.enterPostWaitMaxMs, 1000);
  setDurationValue('after-reply-like-min', settings.afterReplyLikeWaitMinMs, 1000);
  setDurationValue('after-reply-like-max', settings.afterReplyLikeWaitMaxMs, 1000);
  setValue('humanize-actions', settings.humanizeAutomation !== false);
  setValue('human-action-min', settings.humanActionEveryMin);
  setValue('human-action-max', settings.humanActionEveryMax);
  setDurationValue('human-pause-min', settings.humanPauseMinMs, 1000);
  setDurationValue('human-pause-max', settings.humanPauseMaxMs, 1000);
  setDurationValue('human-idle-min', settings.humanIdleMinMs, 1000);
  setDurationValue('human-idle-max', settings.humanIdleMaxMs, 1000);
  setValue('auto-follow', settings.autoFollow);
  setValue('follow-max-followers', settings.followMaxFollowers);
  setValue('follow-max-following', settings.followMaxFollowing);
  setValue('follow-min-ratio', settings.followMinRatioPercent);
  setValue('unfollow-max-per-run', settings.unfollowMaxPerRun);
  setDurationValue('follow-interval', settings.followIntervalMs, 1000);
  setDurationValue('follow-cooldown-min', settings.followCooldownMinMs, 1000);
  setDurationValue('follow-cooldown-max', settings.followCooldownMaxMs, 1000);
  setValue('leaderboard-enabled', settings.leaderboardEnabled);
  setValue('leaderboard-count', settings.leaderboardCount);
  setValue('theme-mode', settings.themeMode || 'system');
  setValue('font-scale', normalizedFontScale(settings.uiFontScale));
  setValue('heat-window-minutes', settings.heatWindowMinutes);
  setValue('trending-threshold', settings.trendingThreshold);
  setValue('viral-threshold', settings.viralThreshold);
  setValue('stalled-threshold', settings.stalledThreshold);
  setValue('high-reply-rate', settings.highReplyRate);
  setValue('high-retweet-rate', settings.highRetweetRate);
  setValue('high-like-rate', settings.highLikeRate);
  setValue('badge-style', settings.badgeStyle);
  updateKeyState();
  renderTemplatePicker();
  updateProviderFields();
  syncLanguageOptionState();
  updateOverviewStatus();
  settingsLoaded = true;
  updateSaveIndicator();
}

function renderTemplatePicker() {
  const select = $('prompt-template');
  select.replaceChildren();
  templateList.forEach((template) => {
    const option = document.createElement('option');
    option.value = template.id;
    option.textContent = template.name || template.id;
    select.appendChild(option);
  });
  selectedTemplateId = templateList.some((t) => t.id === settings.aiSelectedPromptId)
    ? settings.aiSelectedPromptId : (templateList[0]?.id || 'default');
  select.value = selectedTemplateId;
  $('prompt-text').value = templateList.find((t) => t.id === selectedTemplateId)?.prompt || '';
}

function saveCurrentTemplate() {
  const template = templateList.find((item) => item.id === selectedTemplateId);
  if (template) template.prompt = $('prompt-text').value;
}

$('prompt-template').addEventListener('change', () => {
  saveCurrentTemplate();
  selectedTemplateId = $('prompt-template').value;
  $('prompt-text').value = templateList.find((t) => t.id === selectedTemplateId)?.prompt || '';
});

$('ai-provider').addEventListener('change', () => {
  const modelDefaults = { 'x-grok': 'grok-3-latest', gemini: 'gemini-3.5-flash-lite', openai: 'gpt-4o-mini', ollama: 'qwen2.5:3b', pollinations: 'openai', auto: 'gpt-4o-mini' };
  if (new Set(Object.values(modelDefaults)).has($('ai-model').value.trim())) $('ai-model').value = modelDefaults[$('ai-provider').value] || '';
  updateProviderFields();
});
// 开启「按帖子语言回复」后，「仅处理中文帖子」不再生效，这里同步禁用其开关。
function syncLanguageOptionState() {
  const follow = $('follow-post-language');
  const chinese = $('chinese-only');
  if (!follow || !chinese) return;
  const override = follow.checked;
  chinese.disabled = override;
  chinese.closest('.control-row')?.classList.toggle('is-muted', override);
}

function updateProviderFields() {
  const provider = $('ai-provider').value;
  document.querySelectorAll('.provider-openai').forEach((node) => { node.style.display = provider === 'openai' || provider === 'auto' ? 'flex' : 'none'; });
  document.querySelectorAll('.provider-ollama').forEach((node) => { node.style.display = provider === 'ollama' || provider === 'auto' ? 'block' : 'none'; });
  document.querySelectorAll('.api-key-field').forEach((node) => { node.style.display = ['gemini', 'openai', 'auto'].includes(provider) ? 'flex' : 'none'; });
  const temporaryChatField = $('temporary-chat-field');
  if (temporaryChatField) temporaryChatField.style.display = provider === 'x-grok' ? 'flex' : 'none';
  const model = $('ai-model');
  const placeholders = { 'x-grok': 'grok-3-latest', gemini: 'gemini-3.5-flash-lite', openai: 'gpt-4o-mini', ollama: '由 Ollama 模型决定', pollinations: 'openai', auto: '服务商默认模型' };
  model.placeholder = placeholders[provider] || '';
}

$('clear-key').addEventListener('click', () => {
  pendingClearKey = true;
  $('ai-key').value = '';
  $('key-state').textContent = 'API Key 将自动清除';
  scheduleAutoSave('ai', true);
});
$('ai-key').addEventListener('focus', () => {
  const input = $('ai-key');
  if (settings.aiApiKey && input.value === settings.aiApiKey) input.select();
});
$('ai-key').addEventListener('input', () => {
  pendingClearKey = !$('ai-key').value.trim() && Boolean(settings.aiApiKey);
  updateKeyState();
});

async function ensureOptionalHostPermission(provider, baseUrl, ollamaUrl) {
  const urls = [];
  if (['openai', 'auto'].includes(provider) && baseUrl) urls.push(baseUrl);
  if (['ollama', 'auto'].includes(provider) && ollamaUrl) urls.push(ollamaUrl);
  const origins = [];
  for (const value of urls) {
    let url;
    try { url = new URL(value); } catch { throw new Error('AI 服务网址不是有效的网址'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('AI 服务网址必须使用 HTTP 或 HTTPS');
    const pattern = `${url.protocol}//${url.host}/*`;
    if (!origins.includes(pattern)) origins.push(pattern);
  }
  if (!origins.length) return true;
  // Call request directly from the save/test click handler so Edge retains the user gesture.
  return ext.permissions.request({ origins });
}

function buildAiPatch() {
  saveCurrentTemplate();
  const patch = {
    aiProvider: $('ai-provider').value,
    aiModel: $('ai-model').value.trim() || settings.aiModel,
    aiBaseUrl: $('ai-base-url').value.trim() || settings.aiBaseUrl,
    aiOllamaUrl: $('ollama-url').value.trim() || settings.aiOllamaUrl,
    aiOllamaModel: $('ollama-model').value.trim() || settings.aiOllamaModel,
    aiReplyCount: Math.max(1, Math.min(10, Number($('ai-count').value) || 5)),
    aiSysPrompt: $('system-prompt').value.trim() || DEFAULTS.aiSysPrompt,
    aiPromptTemplates: templateList,
    aiSelectedPromptId: selectedTemplateId,
    aiTemporaryChat: $('temporary-chat').checked,
    aiFollowPostLanguage: $('follow-post-language').checked,
  };
  const key = $('ai-key').value.trim();
  if (key) patch.aiApiKey = key;
  else if (pendingClearKey) patch.aiApiKey = '';
  return patch;
}

function updateSaveIndicator() {
  const node = $('settings-save-state');
  if (!node) return;
  if (saveErrorMessage) {
    node.dataset.state = 'error';
    node.textContent = '自动保存失败';
    node.title = saveErrorMessage;
  } else if (autoSaveTimers.size) {
    node.dataset.state = 'pending';
    node.textContent = '等待自动保存';
    node.title = '更改会自动保存';
  } else if (activeSettingsSaves > 0) {
    node.dataset.state = 'saving';
    node.textContent = '正在自动保存';
    node.title = '设置正在同步';
  } else {
    node.dataset.state = 'saved';
    node.textContent = '设置已自动保存';
    node.title = '所有更改已同步';
  }
}

function savePatch(patch, { requestPermissions = false } = {}) {
  // Start a permission request in the click handler itself; autosave never asks
  // for permissions because debounced work has no reliable user gesture.
  const permissionPromise = requestPermissions && patch.aiProvider
    ? ensureOptionalHostPermission(patch.aiProvider, patch.aiBaseUrl, patch.aiOllamaUrl)
    : Promise.resolve(true);
  activeSettingsSaves += 1;
  updateSaveIndicator();
  const previousSave = saveQueue;
  const operation = Promise.all([previousSave, permissionPromise]).then(async ([, permitted]) => {
    if (!permitted) throw new Error('未授权 AI API 主机访问权限，设置未保存');
    const response = await sendMessage({ type: 'XEE_SAVE_SETTINGS', patch });
    if (!response?.ok) throw new Error(response?.error || '保存失败');
    settings = { ...settings, ...(response.settings || {}), ...patch };
    if (Object.prototype.hasOwnProperty.call(patch, 'aiApiKey')) pendingClearKey = false;
    updateOverviewStatus();
    if (Object.prototype.hasOwnProperty.call(patch, 'aiApiKey')) updateKeyState();
    saveErrorMessage = '';
    return settings;
  }).catch((error) => {
    saveErrorMessage = error?.message || '设置同步失败';
    throw error;
  });
  saveQueue = operation.catch(() => undefined);
  return operation.finally(() => {
    activeSettingsSaves = Math.max(0, activeSettingsSaves - 1);
    updateSaveIndicator();
  });
}

function showResult(message, kind = 'success') {
  const result = $('test-result');
  result.hidden = false;
  result.dataset.kind = kind;
  result.textContent = message;
  if (kind === 'success') setTimeout(() => { if (result.textContent === message) result.hidden = true; }, 3200);
}

$('test-ai').addEventListener('click', async () => {
  const button = $('test-ai');
  button.disabled = true;
  showResult('正在测试…', '');
  clearTimeout(autoSaveTimers.get('ai'));
  autoSaveTimers.delete('ai');
  updateSaveIndicator();
  try {
    await savePatch(buildAiPatch(), { requestPermissions: true });
    const provider = $('ai-provider').value;
    let result;
    if (provider === 'x-grok') {
      const tab = await activeTab();
      if (!tab?.id || !/^https:\/\/(?:www\.)?(?:x\.com|pro\.x\.com)\//i.test(tab.url || '')) {
        throw new Error('请先在当前标签页打开 X，再测试内置 Grok');
      }
      result = await ext.tabs.sendMessage(tab.id, { type: 'XEE_POPUP_TEST_GROK', requestId: `popup-${Date.now()}` });
    } else {
      result = await sendMessage({ type: 'XEE_TEST_AI' });
    }
    if (!result?.ok) throw new Error(result?.error || result?.result?.error || '连接测试失败');
    showResult(provider === 'x-grok' ? (result.message || 'Grok 登录态与签名检查通过') : `连接成功：${String(result.text || '').slice(0, 180)}`, 'success');
    await refreshStatus();
  } catch (e) { showResult(e.message || '测试失败', 'error'); }
  finally { button.disabled = false; }
});

function buildAutomationPatch() {
  const number = (id, fallback) => {
    const value = Number($(id).value);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const seconds = (id, fallback) => {
    const raw = $(id).value.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? Math.max(0.01, value) * 1000 : fallback;
  };
  return {
    autoLike: $('auto-like').checked,
    autoReplyDraft: $('auto-draft').checked,
    chineseOnly: $('chinese-only').checked,
    // 「按帖子语言回复」开关在自动化分组里，但读取它的是 AI 侧设置；
    // 切换后需要与其他自动化设置一起保存，否则重新打开设置会恢复为关闭。
    aiFollowPostLanguage: $('follow-post-language').checked,
    aiReplyLanguages: DEFAULTS.aiReplyLanguages.filter((language) => $(`reply-language-${language}`).checked),
    dailyLikeLimit: Math.max(1, Math.min(2000, number('daily-like-limit', 100))),
    dailyReplyLimit: Math.max(1, Math.min(2000, number('daily-reply-limit', 50))),
    fullReplyPerRunLimit: Math.max(1, Math.min(2000, Math.round(number('full-reply-per-run-limit', 10)))),
    ownHandles: $('own-handles').value.trim(),
    blockedUserIds: $('blocked-user-ids').value.trim(),
    enterPostWaitMinMs: seconds('enter-min', 8000),
    enterPostWaitMaxMs: seconds('enter-max', 13000),
    afterReplyLikeWaitMinMs: seconds('after-reply-like-min', 2000),
    afterReplyLikeWaitMaxMs: seconds('after-reply-like-max', 5000),
    humanizeAutomation: $('humanize-actions').checked,
    humanActionEveryMin: Math.max(1, Math.min(50, number('human-action-min', 3))),
    humanActionEveryMax: Math.max(1, Math.min(50, number('human-action-max', 6))),
    humanPauseMinMs: seconds('human-pause-min', 8000),
    humanPauseMaxMs: seconds('human-pause-max', 18000),
    humanIdleMinMs: Math.max(10, seconds('human-idle-min', 300000)),
    humanIdleMaxMs: Math.max(10, seconds('human-idle-max', 600000)),
    autoFollow: $('auto-follow').checked,
    followMaxFollowers: Math.max(1, Math.min(1000000, Math.round(number('follow-max-followers', 5000)))),
    followMaxFollowing: Math.max(1, Math.min(1000000, Math.round(number('follow-max-following', 1000000)))),
    followMinRatioPercent: Math.max(0, Math.min(1000, Math.round(number('follow-min-ratio', 80)))),
    unfollowMaxPerRun: Math.max(1, Math.min(5000, Math.round(number('unfollow-max-per-run', 50)))),
    followIntervalMs: Math.max(10, Math.min(3600000, seconds('follow-interval', 250))),
    followCooldownMinMs: Math.max(1000, Math.min(3600000, seconds('follow-cooldown-min', 120000))),
    followCooldownMaxMs: Math.max(1000, Math.min(3600000, seconds('follow-cooldown-max', 120000))),
  };
}

function buildBadgePatch() {
  const number = (id, fallback) => {
    const value = Number($(id).value);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const rawStalled = $('stalled-threshold').value.trim();
  const stalledValue = rawStalled === '' ? 50 : Number(rawStalled);
  const percentValue = (id, fallback) => {
    const raw = $(id).value.trim();
    if (raw === '') return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  };
  return {
    themeMode: $('theme-mode').value,
    uiFontScale: normalizedFontScale($('font-scale').value),
    leaderboardEnabled: $('leaderboard-enabled').checked,
    leaderboardCount: Math.max(5, Math.min(20, Number($('leaderboard-count').value) || 10)),
    heatWindowMinutes: Math.max(1, Math.min(240, Math.round(number('heat-window-minutes', 15)))),
    trendingThreshold: Math.max(1, number('trending-threshold', 1000)),
    viralThreshold: Math.max(1, number('viral-threshold', 10000)),
    stalledThreshold: Math.max(0, Number.isFinite(stalledValue) ? stalledValue : 50),
    highReplyRate: percentValue('high-reply-rate', 1),
    highRetweetRate: percentValue('high-retweet-rate', 0.5),
    highLikeRate: percentValue('high-like-rate', 3),
    badgeStyle: $('badge-style').value,
  };
}

function showAutomationFeedback(message, kind = 'error') {
  const node = $('automation-feedback');
  node.hidden = false;
  node.dataset.kind = kind;
  node.textContent = message;
}

function showOverviewFeedback(message, kind = 'error') {
  const node = $('overview-feedback');
  node.hidden = false;
  node.dataset.kind = kind;
  node.textContent = message;
}

function updateKeyState() {
  const node = $('key-state');
  if (!node) return;
  if (pendingClearKey) node.textContent = 'API Key 将自动清除';
  else if (settings.aiApiKey || $('ai-key')?.value.trim()) node.textContent = '已配置 Key；输入新值可替换或清空删除，自动保存';
  else node.textContent = '未配置，Grok、Ollama 和 Pollinations 不需要此 Key';
}

function buildAutoSavePatch(group) {
  if (group === 'ai') return buildAiPatch();
  if (group === 'automation') return buildAutomationPatch();
  return buildBadgePatch();
}

async function flushAutoSave(group) {
  clearTimeout(autoSaveTimers.get(group));
  autoSaveTimers.delete(group);
  if (!settingsLoaded) return;

  const patch = buildAutoSavePatch(group);
  saveErrorMessage = '';
  updateSaveIndicator();
  try {
    await savePatch(patch);
    if (group === 'ai') updateKeyState();
    saveErrorMessage = '';
  } catch (error) {
    saveErrorMessage = error?.message || '设置同步失败';
    if (group === 'automation') showAutomationFeedback(saveErrorMessage, 'error');
  }
  updateSaveIndicator();
}

function scheduleAutoSave(group, immediate = false) {
  if (!settingsLoaded) return;
  clearTimeout(autoSaveTimers.get(group));
  autoSaveTimers.delete(group);
  saveErrorMessage = '';
  if (immediate) {
    updateSaveIndicator();
    void flushAutoSave(group);
    return;
  }
  autoSaveTimers.set(group, setTimeout(() => {
    autoSaveTimers.delete(group);
    updateSaveIndicator();
    void flushAutoSave(group);
  }, AUTO_SAVE_DELAY_MS));
  updateSaveIndicator();
}

function onSettingChanged(id, group, immediate) {
  if (id.startsWith('reply-language-')) {
    const selected = DEFAULTS.aiReplyLanguages.filter((language) => $(`reply-language-${language}`).checked);
    if (!selected.length) $(`reply-language-${id.slice('reply-language-'.length)}`).checked = true;
  }
  if (group === 'automation') {
    const feedback = $('automation-feedback');
    feedback.hidden = true;
    feedback.textContent = '';
  }
  if (id === 'theme-mode') {
    settings.themeMode = $('theme-mode').value;
    applyPopupTheme(settings.themeMode);
    updateOverviewStatus();
  }
  if (id === 'font-scale') {
    settings.uiFontScale = normalizedFontScale($('font-scale').value);
    applyPopupFontScale(settings.uiFontScale);
  }
  if (id === 'follow-post-language') {
    syncLanguageOptionState();
    settings.aiFollowPostLanguage = $('follow-post-language').checked;
    // 开关位于自动化分组，「仅处理中文帖子」的禁用状态也依赖它。
    scheduleAutoSave('automation', true);
    return;
  }
  if (id === 'ai-key') {
    pendingClearKey = !$('ai-key').value.trim() && Boolean(settings.aiApiKey);
    updateKeyState();
  }
  scheduleAutoSave(group, immediate);
}

const AUTO_SAVE_GROUPS = {
  ai: ['ai-provider', 'ai-model', 'ai-count', 'ai-base-url', 'ollama-url', 'ollama-model', 'ai-key', 'system-prompt', 'prompt-template', 'prompt-text', 'temporary-chat', 'follow-post-language'],
  automation: ['auto-like', 'auto-draft', 'chinese-only', 'reply-language-en', 'reply-language-zh', 'reply-language-ja', 'reply-language-other', 'daily-like-limit', 'daily-reply-limit', 'full-reply-per-run-limit', 'own-handles', 'blocked-user-ids', 'enter-min', 'enter-max', 'after-reply-like-min', 'after-reply-like-max', 'humanize-actions', 'human-action-min', 'human-action-max', 'human-pause-min', 'human-pause-max', 'human-idle-min', 'human-idle-max', 'auto-follow', 'follow-max-followers', 'follow-max-following', 'follow-min-ratio', 'follow-interval', 'follow-cooldown-min', 'follow-cooldown-max', 'unfollow-max-per-run'],
  display: ['theme-mode', 'font-scale', 'leaderboard-enabled', 'leaderboard-count', 'heat-window-minutes', 'stalled-threshold', 'trending-threshold', 'viral-threshold', 'high-reply-rate', 'high-retweet-rate', 'high-like-rate', 'badge-style'],
};

for (const [group, ids] of Object.entries(AUTO_SAVE_GROUPS)) {
  for (const id of ids) {
    const element = $(id);
    if (!element) continue;
    const immediateOnChange = ['checkbox', 'select-one'].includes(element.type);
    if (!immediateOnChange) element.addEventListener('input', () => onSettingChanged(id, group, false));
    element.addEventListener('change', () => onSettingChanged(id, group, true));
  }
}

const PAGE_AUTOMATION_LIST_FEATURES = new Set(['unfollowNonBlueV', 'followBlueFollowers']);

async function togglePageAutomation(feature, button) {
  const label = PAGE_AUTOMATION_LABELS[feature] || '全自动操作';
  if (!button || button.disabled) return;
  button.dataset.busy = 'true';
  updatePageAutomationUi();
  try {
    const tab = await activeTab();
    if (!isXPage(tab) || !tab.id) throw new Error('请先在当前标签页打开 X');
    await refreshPageAutomationStatus(tab);
    if (!pageAutomationAvailable) throw new Error('当前 X 页面尚未就绪，请刷新页面后重试');
    const response = await ext.tabs.sendMessage(tab.id, { type: 'XEE_PAGE_AUTOMATION_TOGGLE', feature });
    if (!response?.ok) throw new Error(response?.error || `${label}操作失败`);
    if (pageAutomationTabId === tab.id) {
      pageAutomationStatus = {
        autoReplyFull: response.status?.autoReplyFull === true,
        autoFollowFull: response.status?.autoFollowFull === true,
        unfollowNonBlueV: response.status?.unfollowNonBlueV === true,
        followBlueFollowers: response.status?.followBlueFollowers === true,
      };
      pageAutomationAvailable = true;
      updatePageAutomationUi();
      const action = pageAutomationStatus[feature] ? '启用' : '停止';
      const hint = pageAutomationStatus[feature] && PAGE_AUTOMATION_LIST_FEATURES.has(feature)
        ? '，请保持 X 页面打开'
        : '';
      showOverviewFeedback(`${label}已在当前标签页${action}${hint}`, 'success');
    }
  } catch (error) {
    showOverviewFeedback(error?.message || `${label}操作失败`, 'error');
  } finally {
    delete button.dataset.busy;
    updatePageAutomationUi();
  }
}

for (const [id, feature] of [
  ['auto-follow-full', 'autoFollowFull'],
  ['auto-reply-full', 'autoReplyFull'],
  ['unfollow-non-blue', 'unfollowNonBlueV'],
  ['follow-blue-followers', 'followBlueFollowers'],
]) {
  $(id).addEventListener('click', (event) => void togglePageAutomation(feature, event.currentTarget));
}

async function refreshStatus() {

  try {
    const response = await sendMessage({ type: 'XEE_GET_STATUS' });
    if (!response?.ok) throw new Error(response?.error || '状态读取失败');
    const status = response.status || {};
    $('reply-count').textContent = `${status.replyCount || 0} / ${status.draftCount || 0}`;
    $('like-count').textContent = String(status.likeCount || 0);
    $('follow-count').textContent = String(status.followCount || 0);
    followCooldownUntil = Math.max(followCooldownUntil, Number(status.followCooldownUntil) || 0);
    renderFollowCooldown();
    $('last-request').textContent = status.lastAiReq || '尚无记录';
    $('last-response').textContent = status.lastAiResp || '尚无记录';
    const tab = await activeTab();
    if (isXPage(tab)) setHeaderStatus('ready', 'X 页面');
    else setHeaderStatus('', '未在 X');
    await refreshPageAutomationStatus(tab);
    return status;
  } catch (_) {
    setHeaderStatus('error', '离线');
    return null;
  }
}

setInterval(() => {
  if (!document.hidden) void refreshStatus();
}, 15000);
setInterval(renderFollowCooldown, 1000);
ext.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !changes.followCooldownUntil) return;
  followCooldownUntil = Number(changes.followCooldownUntil.newValue) || 0;
  renderFollowCooldown();
});

$('open-x').addEventListener('click', async () => {
  await ext.tabs.create({ url: 'https://x.com/home' });
  window.close();
});
$('run-current').addEventListener('click', async () => {
  try {
    const tab = await activeTab();
    if (!tab?.id || !/^https:\/\/(?:www\.)?(?:x\.com|pro\.x\.com)\//i.test(tab.url || '')) {
      showOverviewFeedback('请先打开 X 时间线，再处理当前帖子', 'error');
      return;
    }
    await ext.tabs.sendMessage(tab.id, { type: 'XEE_COMMAND', command: 'run-active-post' });
    showOverviewFeedback('已发送处理指令；回复内容只会写入草稿', 'success');
  } catch (e) { showOverviewFeedback(e.message || '无法连接 X 页面', 'error'); }
});

$('view-logs').addEventListener('click', async () => {
  const panel = $('logs-panel');
  panel.hidden = !panel.hidden;
  $('view-logs').setAttribute('aria-expanded', String(!panel.hidden));
  if (panel.hidden) return;
  try {
    const { logs = [] } = await ext.storage.local.get(['logs']);
    $('logs-content').textContent = logs.length ? logs.join('\n') : '暂无日志';
  } catch (_) { $('logs-content').textContent = '读取日志失败'; }
});
$('close-logs').addEventListener('click', () => {
  $('logs-panel').hidden = true;
  $('view-logs').setAttribute('aria-expanded', 'false');
});
$('view-diagnostics').addEventListener('click', () => {
  const panel = $('diagnostics-panel');
  panel.hidden = !panel.hidden;
  $('view-diagnostics').setAttribute('aria-expanded', String(!panel.hidden));
});
$('close-diagnostics').addEventListener('click', () => {
  $('diagnostics-panel').hidden = true;
  $('view-diagnostics').setAttribute('aria-expanded', 'false');
});

(async () => {
  try {
    await loadSettings();
    await refreshStatus();
  } catch (e) {
    setHeaderStatus('error', '初始化失败');
    showResult(e.message || '初始化失败', 'error');
  }
})();
