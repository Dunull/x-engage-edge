const DEFAULTS = {
  trending: 1000,
  viral: 10000,
  lowVelocityThreshold: 20,
  badgeStyle: 'pill-solid',
  showBookmarkCount: true,
  aiProvider: 'x-grok',
  aiModel: 'grok-3-latest',
  aiBaseUrl: 'https://api.openai.com/v1',
  aiOllamaUrl: 'http://127.0.0.1:11434/api/generate',
  aiOllamaModel: 'qwen2.5:3b',
  aiSysPrompt: '你是 X 上的普通用户。按照用户指令生成自然、具体、可直接发布的候选回复；只输出候选回复正文，不要解释。',
  aiPromptTemplates: [
    { id: 'default', name: '默认评论', prompt: '[推文内容]\n\n为我生成针对该推文的{count}条评论，每条评论用代码块包裹' },
    { id: 'short', name: '短评（15字内）', prompt: '[推文内容]\n\n生成{count}条15字以内的口语短评，每条用代码块包裹' },
    { id: 'friendly', name: '友好互动', prompt: '[推文内容]\n\n生成{count}条友好、真诚的互动评论，每条用代码块包裹' },
    { id: 'question', name: '提问引导', prompt: '[推文内容]\n\n生成{count}条能引导讨论的提问式评论，每条用代码块包裹' },
  ],
  aiSelectedPromptId: 'default',
  aiTemporaryChat: true,
  aiReplyCount: 5,
  autoLike: false,
  autoReplyDraft: false,
  autoReplyFull: false,
  dailyLikeLimit: 100,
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
  followIntervalMs: 60000,
  ownHandles: '',
  followTarget: '',
  autoFollow: false,
  autoFollowFull: false,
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
const autoSaveTimers = new Map();
const darkScheme = window.matchMedia?.('(prefers-color-scheme: dark)') || null;

const $ = (id) => document.getElementById(id);

function parseFollowTargets(value) {
  return Array.from(new Set(String(value || '').normalize('NFKC').split(/[,;\n]+/u)
    .map((part) => part.trim().replace(/\s+/g, ' ').toLocaleLowerCase())
    .filter(Boolean)));
}

function hasFollowTargets(value) {
  return parseFollowTargets(value).length > 0;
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
    overview.title = remainingMs ? 'X 关注限流后暂停自动关注 2 分钟' : '当前没有关注冷却';
  }
  const panel = $('follow-cooldown');
  if (panel) {
    panel.hidden = !remainingMs;
    panel.textContent = remainingMs ? `检测到关注限流，自动关注暂停：${formatted}` : '未触发关注冷却。';
  }
}

function updateOverviewStatus() {
  const flags = [
    ['overview-auto-like', settings.autoLike],
    ['overview-auto-draft', settings.autoReplyDraft],
    ['overview-auto-follow', settings.autoFollow],
    ['overview-auto-follow-full', settings.autoFollowFull],
    ['overview-auto-reply-full', settings.autoReplyFull],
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
  renderFollowCooldown();
}

async function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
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
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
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
  setValue('auto-like', settings.autoLike);
  setValue('auto-draft', settings.autoReplyDraft);
  setValue('auto-reply-full', settings.autoReplyFull);
  setValue('auto-follow-full', settings.autoFollowFull);
  setValue('chinese-only', settings.chineseOnly);
  setValue('daily-like-limit', settings.dailyLikeLimit);
  setValue('own-handles', settings.ownHandles);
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
  setValue('follow-target', settings.followTarget);
  setDurationValue('follow-interval', settings.followIntervalMs, 1000);
  setValue('leaderboard-enabled', settings.leaderboardEnabled);
  setValue('leaderboard-count', settings.leaderboardCount);
  setValue('theme-mode', settings.themeMode || 'system');
  setValue('trending-threshold', settings.trending);
  setValue('viral-threshold', settings.viral);
  setValue('low-velocity-threshold', settings.lowVelocityThreshold);
  setValue('badge-style', settings.badgeStyle);
  setValue('show-bookmarks', settings.showBookmarkCount);
  updateKeyState();
  $('follow-target-warning').hidden = !((settings.autoFollow || settings.autoFollowFull) && !hasFollowTargets(settings.followTarget));
  renderTemplatePicker();
  updateProviderFields();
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
  const modelDefaults = { 'x-grok': 'grok-3-latest', gemini: 'gemini-2.5-flash', openai: 'gpt-4o-mini', ollama: 'qwen2.5:3b', pollinations: 'openai', auto: 'gpt-4o-mini' };
  if (new Set(Object.values(modelDefaults)).has($('ai-model').value.trim())) $('ai-model').value = modelDefaults[$('ai-provider').value] || '';
  updateProviderFields();
});
function updateProviderFields() {
  const provider = $('ai-provider').value;
  document.querySelectorAll('.provider-openai').forEach((node) => { node.style.display = provider === 'openai' || provider === 'auto' ? 'flex' : 'none'; });
  document.querySelectorAll('.provider-ollama').forEach((node) => { node.style.display = provider === 'ollama' || provider === 'auto' ? 'block' : 'none'; });
  document.querySelectorAll('.api-key-field').forEach((node) => { node.style.display = ['gemini', 'openai', 'auto'].includes(provider) ? 'flex' : 'none'; });
  const model = $('ai-model');
  const placeholders = { 'x-grok': 'grok-3-latest', gemini: 'gemini-2.5-flash', openai: 'gpt-4o-mini', ollama: '由 Ollama 模型决定', pollinations: 'openai', auto: '服务商默认模型' };
  model.placeholder = placeholders[provider] || '';
}

$('clear-key').addEventListener('click', () => {
  pendingClearKey = true;
  $('ai-key').value = '';
  $('key-state').textContent = 'API Key 将自动清除。';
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
    try { url = new URL(value); } catch { throw new Error('AI 服务网址不是有效的网址。'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('AI 服务网址必须使用 HTTP 或 HTTPS。');
    const pattern = `${url.protocol}//${url.host}/*`;
    if (!origins.includes(pattern)) origins.push(pattern);
  }
  if (!origins.length) return true;
  // Call request directly from the save/test click handler so Edge retains the user gesture.
  return chrome.permissions.request({ origins });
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
    if (!permitted) throw new Error('未授权 AI API 主机访问权限，设置未保存。');
    const response = await sendMessage({ type: 'XEE_SAVE_SETTINGS', patch });
    if (!response?.ok) throw new Error(response?.error || '保存失败。');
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
        throw new Error('请先在当前标签页打开 X，再测试内置 Grok。');
      }
      result = await chrome.tabs.sendMessage(tab.id, { type: 'XEE_POPUP_TEST_GROK', requestId: `popup-${Date.now()}` });
    } else {
      result = await sendMessage({ type: 'XEE_TEST_AI' });
    }
    if (!result?.ok) throw new Error(result?.error || result?.result?.error || '连接测试失败。');
    showResult(provider === 'x-grok' ? (result.message || 'Grok 登录态与签名检查通过。') : `连接成功：${String(result.text || '').slice(0, 180)}`, 'success');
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
    autoReplyFull: $('auto-reply-full').checked,
    chineseOnly: $('chinese-only').checked,
    dailyLikeLimit: Math.max(1, Math.min(2000, number('daily-like-limit', 100))),
    ownHandles: $('own-handles').value.trim(),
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
    autoFollowFull: $('auto-follow-full').checked,
    followTarget: $('follow-target').value.trim(),
    followIntervalMs: Math.max(10, Math.min(3600000, seconds('follow-interval', 60000))),
  };
}

function buildBadgePatch() {
  const number = (id, fallback) => {
    const value = Number($(id).value);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  const rawLowVelocity = $('low-velocity-threshold').value.trim();
  const lowVelocityValue = rawLowVelocity === '' ? 20 : Number(rawLowVelocity);
  return {
    themeMode: $('theme-mode').value,
    leaderboardEnabled: $('leaderboard-enabled').checked,
    leaderboardCount: Math.max(5, Math.min(20, Number($('leaderboard-count').value) || 10)),
    trending: Math.max(1, number('trending-threshold', 1000)),
    viral: Math.max(1, number('viral-threshold', 10000)),
    lowVelocityThreshold: Math.max(0, Number.isFinite(lowVelocityValue) ? lowVelocityValue : 20),
    badgeStyle: $('badge-style').value,
    showBookmarkCount: $('show-bookmarks').checked,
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
  if (pendingClearKey) node.textContent = 'API Key 将自动清除。';
  else if (settings.aiApiKey || $('ai-key')?.value.trim()) node.textContent = '已配置 Key；输入新值可替换或清空删除，自动保存。';
  else node.textContent = '未配置。Grok、Ollama 和 Pollinations 不需要此 Key。';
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

  let patch = buildAutoSavePatch(group);
  saveErrorMessage = '';
  if (group === 'automation' && (patch.autoFollow || patch.autoFollowFull) && !hasFollowTargets(patch.followTarget)) {
    patch = { ...patch, autoFollow: false, autoFollowFull: false };
    $('auto-follow').checked = false;
    $('auto-follow-full').checked = false;
    $('follow-target-warning').hidden = false;
    showAutomationFeedback('关注匹配字符为空，已关闭自动关注。');
  }
  updateSaveIndicator();
  try {
    await savePatch(patch);
    if (group === 'ai') updateKeyState();
    if (group === 'automation') {
      $('follow-target-warning').hidden = !((settings.autoFollow || settings.autoFollowFull) && !hasFollowTargets(settings.followTarget));
    }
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
  if (id === 'ai-key') {
    pendingClearKey = !$('ai-key').value.trim() && Boolean(settings.aiApiKey);
    updateKeyState();
  }
  if (id === 'follow-target') {
    $('follow-target-warning').hidden = hasFollowTargets($('follow-target').value)
      || !($('auto-follow').checked || $('auto-follow-full').checked);
  }
  if (id === 'auto-follow' || id === 'auto-follow-full') {
    const selectedToggle = id === 'auto-follow' ? $('auto-follow') : $('auto-follow-full');
    if (selectedToggle.checked && !hasFollowTargets($('follow-target').value)) {
      selectedToggle.checked = false;
      $('follow-target-warning').hidden = false;
      if (id === 'auto-follow-full') showOverviewFeedback('请先在「自动化」设置中填写关注匹配字符，再开启全自动关注。');
      else showAutomationFeedback('请先填写至少一个关注匹配字符，再开启自动关注。');
    } else {
      $('follow-target-warning').hidden = hasFollowTargets($('follow-target').value)
        || !($('auto-follow').checked || $('auto-follow-full').checked);
    }
  }
  scheduleAutoSave(group, immediate);
}

const AUTO_SAVE_GROUPS = {
  ai: ['ai-provider', 'ai-model', 'ai-count', 'ai-base-url', 'ollama-url', 'ollama-model', 'ai-key', 'system-prompt', 'prompt-template', 'prompt-text', 'temporary-chat'],
  automation: ['auto-like', 'auto-draft', 'auto-reply-full', 'chinese-only', 'daily-like-limit', 'own-handles', 'enter-min', 'enter-max', 'after-reply-like-min', 'after-reply-like-max', 'humanize-actions', 'human-action-min', 'human-action-max', 'human-pause-min', 'human-pause-max', 'human-idle-min', 'human-idle-max', 'auto-follow', 'auto-follow-full', 'follow-target', 'follow-interval'],
  display: ['theme-mode', 'leaderboard-enabled', 'leaderboard-count', 'trending-threshold', 'viral-threshold', 'low-velocity-threshold', 'badge-style', 'show-bookmarks'],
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

async function refreshStatus() {

  try {
    const response = await sendMessage({ type: 'XEE_GET_STATUS' });
    if (!response?.ok) throw new Error(response?.error || '状态读取失败');
    const status = response.status || {};
    $('reply-count').textContent = `${status.replyCount || 0} / ${status.draftCount || 0}`;
    $('like-count').textContent = String(status.likeCount || 0);
    followCooldownUntil = Math.max(followCooldownUntil, Number(status.followCooldownUntil) || 0);
    renderFollowCooldown();
    $('last-request').textContent = status.lastAiReq || '尚无记录';
    $('last-response').textContent = status.lastAiResp || '尚无记录';
    const tab = await activeTab();
    if (/^https:\/\/(?:www\.)?(?:x\.com|pro\.x\.com)\//i.test(tab?.url || '')) setHeaderStatus('ready', 'X 页面');
    else setHeaderStatus('', '未在 X');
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
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !changes.followCooldownUntil) return;
  followCooldownUntil = Number(changes.followCooldownUntil.newValue) || 0;
  renderFollowCooldown();
});

$('open-x').addEventListener('click', async () => {
  await chrome.tabs.create({ url: 'https://x.com/home' });
  window.close();
});
$('run-current').addEventListener('click', async () => {
  try {
    const tab = await activeTab();
    if (!tab?.id || !/^https:\/\/(?:www\.)?(?:x\.com|pro\.x\.com)\//i.test(tab.url || '')) {
      showOverviewFeedback('请先打开 X 时间线，再处理当前帖子。', 'error');
      return;
    }
    await chrome.tabs.sendMessage(tab.id, { type: 'XEE_COMMAND', command: 'run-active-post' });
    showOverviewFeedback('已发送处理指令；回复内容只会写入草稿。', 'success');
  } catch (e) { showOverviewFeedback(e.message || '无法连接 X 页面', 'error'); }
});

$('view-logs').addEventListener('click', async () => {
  const panel = $('logs-panel');
  panel.hidden = !panel.hidden;
  if (panel.hidden) return;
  try {
    const { logs = [] } = await chrome.storage.local.get(['logs']);
    $('logs-content').textContent = logs.length ? logs.join('\n') : '暂无日志';
  } catch (_) { $('logs-content').textContent = '读取日志失败'; }
});
$('close-logs').addEventListener('click', () => { $('logs-panel').hidden = true; });

(async () => {
  try {
    await loadSettings();
    await refreshStatus();
  } catch (e) {
    setHeaderStatus('error', '初始化失败');
    showResult(e.message || '初始化失败', 'error');
  }
})();
