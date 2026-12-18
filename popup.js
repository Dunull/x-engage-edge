const DEFAULTS = {
  trending: 1000,
  viral: 10000,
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
  dailyReplyLimit: 20,
  dailyLikeLimit: 100,
  chineseOnly: true,
  replyDelayMinMs: 25000,
  replyDelayMaxMs: 70000,
  afterReplyLikeWaitMinMs: 2000,
  afterReplyLikeWaitMaxMs: 5000,
  afterLikeExitWaitMinMs: 3000,
  afterLikeExitWaitMaxMs: 8000,
  enterPostWaitMinMs: 8000,
  enterPostWaitMaxMs: 13000,
  humanizeAutomation: true,
  humanActionEveryMin: 3,
  humanActionEveryMax: 6,
  humanPauseMinMs: 8000,
  humanPauseMaxMs: 18000,
  humanIdleMinMs: 300000,
  humanIdleMaxMs: 600000,
  followIntervalMinMs: 2000,
  followIntervalMaxMs: 5000,
  ownHandles: '',
  followTarget: '',
  autoFollow: false,
  leaderboardEnabled: false,
  leaderboardCount: 10,
};

let settings = { ...DEFAULTS };
let templateList = [];
let selectedTemplateId = 'default';
let pendingClearKey = false;
let previousProvider = 'x-grok';

const $ = (id) => document.getElementById(id);

function hasFollowTargets(value) {
  return String(value || '').split(/[\s,;]+/)
    .map((part) => part.replace(/^@/, '').trim().toLowerCase())
    .some((handle) => /^[a-z0-9_]{1,15}$/.test(handle));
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

function fillForm() {
  setValue('ai-provider', settings.aiProvider);
  previousProvider = settings.aiProvider;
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
  setValue('auto-full', settings.autoReplyFull);
  setValue('chinese-only', settings.chineseOnly);
  setValue('daily-reply-limit', settings.dailyReplyLimit);
  setValue('daily-like-limit', settings.dailyLikeLimit);
  setValue('own-handles', settings.ownHandles);
  setValue('enter-min', Math.round(Number(settings.enterPostWaitMinMs) / 1000));
  setValue('enter-max', Math.round(Number(settings.enterPostWaitMaxMs) / 1000));
  setValue('reply-min', Math.round(Number(settings.replyDelayMinMs) / 1000));
  setValue('reply-max', Math.round(Number(settings.replyDelayMaxMs) / 1000));
  setValue('after-reply-like-min', Math.round(Number(settings.afterReplyLikeWaitMinMs) / 1000));
  setValue('after-reply-like-max', Math.round(Number(settings.afterReplyLikeWaitMaxMs) / 1000));
  setValue('after-like-exit-min', Math.round(Number(settings.afterLikeExitWaitMinMs) / 1000));
  setValue('after-like-exit-max', Math.round(Number(settings.afterLikeExitWaitMaxMs) / 1000));
  setValue('humanize-actions', settings.humanizeAutomation !== false);
  setValue('human-action-min', settings.humanActionEveryMin);
  setValue('human-action-max', settings.humanActionEveryMax);
  setValue('human-pause-min', Math.round(Number(settings.humanPauseMinMs) / 1000));
  setValue('human-pause-max', Math.round(Number(settings.humanPauseMaxMs) / 1000));
  setValue('human-idle-min', Math.round(Number(settings.humanIdleMinMs) / 60000));
  setValue('human-idle-max', Math.round(Number(settings.humanIdleMaxMs) / 60000));
  setValue('auto-follow', settings.autoFollow);
  setValue('follow-target', settings.followTarget);
  setValue('leaderboard-count', settings.leaderboardCount);
  setValue('trending-threshold', settings.trending);
  setValue('viral-threshold', settings.viral);
  setValue('badge-style', settings.badgeStyle);
  setValue('show-bookmarks', settings.showBookmarkCount);
  $('key-state').textContent = settings.aiApiKey
    ? '已配置 Key（已用圆点隐藏）；输入新值可替换，点「清除」可删除。'
    : '未配置。Grok、Ollama 和 Pollinations 不需要此 Key。';
  $('quick-auto-like').checked = Boolean(settings.autoLike);
  $('quick-auto-draft').checked = Boolean(settings.autoReplyDraft);
  $('quick-auto-full').checked = Boolean(settings.autoReplyFull);
  $('quick-auto-follow').checked = Boolean(settings.autoFollow);
  $('quick-leaderboard').checked = Boolean(settings.leaderboardEnabled);
  $('full-auto-warning').hidden = !settings.autoReplyFull;
  $('follow-target-warning').hidden = !(settings.autoFollow && !hasFollowTargets(settings.followTarget));
  renderTemplatePicker();
  updateProviderFields();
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
  previousProvider = $('ai-provider').value;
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
  $('key-state').textContent = '保存时会删除已保存的 API Key。';
});
$('ai-key').addEventListener('focus', () => {
  const input = $('ai-key');
  if (settings.aiApiKey && input.value === settings.aiApiKey) input.select();
});
$('ai-key').addEventListener('input', () => {
  if ($('ai-key').value.trim()) pendingClearKey = false;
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

async function savePatch(patch, showToast = true) {
  if (patch.aiProvider) {
    const permitted = await ensureOptionalHostPermission(patch.aiProvider, patch.aiBaseUrl, patch.aiOllamaUrl);
    if (!permitted) throw new Error('未授权 AI API 主机访问权限，设置未保存。');
  }
  const response = await sendMessage({ type: 'XEE_SAVE_SETTINGS', patch });
  if (!response?.ok) throw new Error(response?.error || '保存失败。');
  settings = { ...settings, ...(response.settings || {}) };
  if (Object.prototype.hasOwnProperty.call(patch, 'aiApiKey')) pendingClearKey = false;
  if (showToast) showResult('设置已保存。', 'success');
  return response.settings;
}

function showResult(message, kind = 'success') {
  const result = $('test-result');
  result.hidden = false;
  result.dataset.kind = kind;
  result.textContent = message;
  if (kind === 'success') setTimeout(() => { if (result.textContent === message) result.hidden = true; }, 3200);
}

$('save-ai').addEventListener('click', async () => {
  const button = $('save-ai');
  button.disabled = true;
  try {
    await savePatch(buildAiPatch());
    $('ai-key').value = settings.aiApiKey || '';
    $('key-state').textContent = settings.aiApiKey
      ? '已配置 Key（已用圆点隐藏）；输入新值可替换，点「清除」可删除。'
      : '未配置。Grok、Ollama 和 Pollinations 不需要此 Key。';
  } catch (e) { showResult(e.message || '保存失败', 'error'); }
  finally { button.disabled = false; }
});

$('test-ai').addEventListener('click', async () => {
  const button = $('test-ai');
  button.disabled = true;
  showResult('正在测试…', '');
  try {
    await savePatch(buildAiPatch(), false);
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
    return Number.isFinite(value) && value >= 0 ? value * 1000 : fallback;
  };
  const minutes = (id, fallback) => {
    const raw = $(id).value.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value * 60000 : fallback;
  };
  return {
    autoLike: $('auto-like').checked,
    autoReplyDraft: $('auto-draft').checked,
    autoReplyFull: $('auto-full').checked,
    chineseOnly: $('chinese-only').checked,
    dailyReplyLimit: Math.max(1, Math.min(500, number('daily-reply-limit', 20))),
    dailyLikeLimit: Math.max(1, Math.min(2000, number('daily-like-limit', 100))),
    ownHandles: $('own-handles').value.trim(),
    enterPostWaitMinMs: seconds('enter-min', 8000),
    enterPostWaitMaxMs: seconds('enter-max', 13000),
    replyDelayMinMs: seconds('reply-min', 25000),
    replyDelayMaxMs: seconds('reply-max', 70000),
    afterReplyLikeWaitMinMs: seconds('after-reply-like-min', 2000),
    afterReplyLikeWaitMaxMs: seconds('after-reply-like-max', 5000),
    afterLikeExitWaitMinMs: seconds('after-like-exit-min', 3000),
    afterLikeExitWaitMaxMs: seconds('after-like-exit-max', 8000),
    humanizeAutomation: $('humanize-actions').checked,
    humanActionEveryMin: Math.max(1, Math.min(50, number('human-action-min', 3))),
    humanActionEveryMax: Math.max(1, Math.min(50, number('human-action-max', 6))),
    humanPauseMinMs: seconds('human-pause-min', 8000),
    humanPauseMaxMs: seconds('human-pause-max', 18000),
    humanIdleMinMs: Math.max(60000, minutes('human-idle-min', 300000)),
    humanIdleMaxMs: Math.max(60000, minutes('human-idle-max', 600000)),
    autoFollow: $('auto-follow').checked,
    followTarget: $('follow-target').value.trim(),
  };
}

function buildBadgePatch() {
  const number = (id, fallback) => {
    const value = Number($(id).value);
    return Number.isFinite(value) && value > 0 ? value : fallback;
  };
  return {
    trending: Math.max(1, number('trending-threshold', 1000)),
    viral: Math.max(1, number('viral-threshold', 10000)),
    badgeStyle: $('badge-style').value,
    showBookmarkCount: $('show-bookmarks').checked,
  };
}

function confirmFullAutoReply() {
  return window.confirm('全自动回复会直接发布第一条 AI 候选。确认已设置每日上限和延迟，并愿意承担发布风险吗？');
}

function showAutomationFeedback(message, kind = 'error') {
  const node = $('automation-feedback');
  node.hidden = false;
  node.dataset.kind = kind;
  node.textContent = message;
}

function syncQuickToggleInputs() {
  $('quick-auto-like').checked = Boolean(settings.autoLike);
  $('quick-auto-draft').checked = Boolean(settings.autoReplyDraft);
  $('quick-auto-full').checked = Boolean(settings.autoReplyFull);
  $('quick-auto-follow').checked = Boolean(settings.autoFollow);
  $('quick-leaderboard').checked = Boolean(settings.leaderboardEnabled);
  $('full-auto-warning').hidden = !settings.autoReplyFull;
  $('follow-target-warning').hidden = !(settings.autoFollow && !hasFollowTargets(settings.followTarget));
}

function syncAutomationQuickInputs() {
  syncQuickToggleInputs();
  $('auto-like').checked = Boolean(settings.autoLike);
  $('auto-draft').checked = Boolean(settings.autoReplyDraft);
  $('auto-full').checked = Boolean(settings.autoReplyFull);
  $('auto-follow').checked = Boolean(settings.autoFollow);
}

$('auto-full').addEventListener('change', () => {
  if ($('auto-full').checked && !settings.autoReplyFull && !confirmFullAutoReply()) {
    $('auto-full').checked = false;
  }
  $('quick-auto-full').checked = $('auto-full').checked;
});

$('save-automation').addEventListener('click', async () => {
  const button = $('save-automation');
  button.disabled = true;
  try {
    const patch = buildAutomationPatch();
    if (patch.autoFollow && !hasFollowTargets(patch.followTarget)) {
      activateTab('automation');
      $('follow-target').focus();
      throw new Error('请先填写至少一个有效的 X 用户名，再保存全自动关注设置。');
    }
    const next = await savePatch(patch);
    syncAutomationQuickInputs();
    $('follow-target-warning').hidden = !(next.autoFollow && !hasFollowTargets(next.followTarget));
    showAutomationFeedback('自动化设置已保存。', 'success');
  } catch (e) { showAutomationFeedback(e.message || '保存失败', 'error'); }
  finally { button.disabled = false; }
});

$('save-badges').addEventListener('click', async () => {
  const button = $('save-badges');
  button.disabled = true;
  try { await savePatch(buildBadgePatch()); }
  catch (e) { showResult(e.message || '保存失败', 'error'); }
  finally { button.disabled = false; }
});

function showQuickFeedback(message, kind = 'error') {
  const node = $('quick-feedback');
  node.hidden = false;
  node.dataset.kind = kind;
  node.textContent = message;
}

function clearQuickFeedback() {
  $('quick-feedback').hidden = true;
  $('quick-feedback').textContent = '';
}

async function quickToggle(key, value) {
  clearQuickFeedback();
  if (key === 'autoFollow' && value && !hasFollowTargets(settings.followTarget)) {
    $('quick-auto-follow').checked = false;
    $('follow-target-warning').hidden = false;
    activateTab('automation');
    $('follow-target').focus();
    showQuickFeedback('请先在「自动化」设置中填写有效的关注用户名，再开启全自动关注。');
    showAutomationFeedback('请先填写有效的关注用户名并保存，再开启全自动关注。');
    return;
  }
  try {
    const result = await savePatch({ [key]: value }, false);
    settings = { ...settings, ...(result || {}) };
    syncQuickToggleInputs();
    const advancedInput = { autoLike: 'auto-like', autoReplyDraft: 'auto-draft', autoReplyFull: 'auto-full', autoFollow: 'auto-follow' }[key];
    if (advancedInput) $(advancedInput).checked = Boolean(settings[key]);
  } catch (e) {
    showQuickFeedback(e.message || '保存失败');
    syncQuickToggleInputs();
    const advancedInput = { autoLike: 'auto-like', autoReplyDraft: 'auto-draft', autoReplyFull: 'auto-full', autoFollow: 'auto-follow' }[key];
    if (advancedInput) $(advancedInput).checked = Boolean(settings[key]);
  }
}
$('quick-auto-like').addEventListener('change', () => quickToggle('autoLike', $('quick-auto-like').checked));
$('quick-auto-draft').addEventListener('change', () => quickToggle('autoReplyDraft', $('quick-auto-draft').checked));
$('quick-auto-full').addEventListener('change', () => {
  const enabled = $('quick-auto-full').checked;
  if (enabled && !settings.autoReplyFull && !confirmFullAutoReply()) {
    $('quick-auto-full').checked = Boolean(settings.autoReplyFull);
    return;
  }
  quickToggle('autoReplyFull', enabled);
});
$('quick-auto-follow').addEventListener('change', () => quickToggle('autoFollow', $('quick-auto-follow').checked));
$('quick-leaderboard').addEventListener('change', () => quickToggle('leaderboardEnabled', $('quick-leaderboard').checked));
$('leaderboard-count').addEventListener('change', async () => {
  clearQuickFeedback();
  const previous = Number(settings.leaderboardCount) || 10;
  const value = Math.max(5, Math.min(20, Number($('leaderboard-count').value) || 10));
  try {
    const result = await savePatch({ leaderboardCount: value }, false);
    settings = { ...settings, ...(result || { leaderboardCount: value }) };
    $('leaderboard-count').value = String(settings.leaderboardCount || value);
  } catch (e) {
    $('leaderboard-count').value = String(previous);
    showQuickFeedback(e.message || '保存榜单数量失败');
  }
});
$('auto-like').addEventListener('change', () => { $('quick-auto-like').checked = $('auto-like').checked; });
$('auto-draft').addEventListener('change', () => { $('quick-auto-draft').checked = $('auto-draft').checked; });
$('auto-follow').addEventListener('change', () => { $('quick-auto-follow').checked = $('auto-follow').checked; });

async function refreshStatus() {
  try {
    const response = await sendMessage({ type: 'XEE_GET_STATUS' });
    if (!response?.ok) throw new Error(response?.error || '状态读取失败');
    const status = response.status || {};
    $('reply-count').textContent = `${status.replyCount || 0} / ${status.draftCount || 0}`;
    $('like-count').textContent = String(status.likeCount || 0);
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

$('refresh-status').addEventListener('click', refreshStatus);
$('open-x').addEventListener('click', async () => {
  await chrome.tabs.create({ url: 'https://x.com/home' });
  window.close();
});
$('run-current').addEventListener('click', async () => {
  try {
    const tab = await activeTab();
    if (!tab?.id || !/^https:\/\/(?:www\.)?(?:x\.com|pro\.x\.com)\//i.test(tab.url || '')) {
      showResult('请先打开 X 时间线，再处理当前帖子。', 'error');
      return;
    }
    await chrome.tabs.sendMessage(tab.id, { type: 'XEE_COMMAND', command: 'run-active-post' });
    showResult('已发送处理指令；回复内容只会写入草稿。', 'success');
  } catch (e) { showResult(e.message || '无法连接 X 页面', 'error'); }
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
